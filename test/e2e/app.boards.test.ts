// E2E of collapsing and maximizing a board (boards.ts, board-rules.ts), on empty panes (no agent), hidden window, private
// home/pipe, real tetherd:
//   1. a desk of a row of two frames (A | B) over a frame C as wide as the desk: C's collapse pin shrinks it to its strip
//      and the row takes the room, in one pass (boardStats); the pin opens it back to its size;
//   2. B alone in its column, collapsed, is a rail (its tab standing up) and A takes the width; A collapsed too: no rail
//      (never every column), both draw only their strip; a click on the rail opens B at its old width;
//   3. maximize: the board alone on the desk; the restore pin and a double click on the strip's empty space bring the desk
//      back (Esc never does: it is the agent's) with every size as it was, the collapsed board included; a maximized board is never saved;
//   3b. both board commands are in the palette; the person's keybindings.json gives frame.toggle-maximize a key
//      (Ctrl+Alt+M maximizes and restores) and its plain "escape" for frame.toggle-collapse is ignored (Esc is the agent's);
//   4. a collapsed board is saved (`collapsed` in the desk's layout) and comes back collapsed after a reload;
//   5. the "⋯" leads with the board's two rows; a frame split in two groups collapses a group inside it; a thin rule
//      stands before the board's pair of pins;
//   6. the builder's pill exists only in "Montar a mesa": a block per board, the count, a click collapses or expands, a
//      double click leaves the mode, "Concluir" leaves.
// BOARDS_SHOTS=<folder> writes a screenshot of each step there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  runCommand(id: string): Promise<string>
  connection(): { connected: boolean; pid?: number } | undefined
  layout(): { desks: { collapsed?: string[]; frames: { grid: Record<string, unknown>; views: Record<string, { grid: Record<string, unknown> }> } }[]; activeDesk: string }
  boardStats(): { passes: number; writes: number }
  keyTable(): { keys: string; command: string; where: string[]; source: string }[]
  palette(): { open: boolean; shown: string[]; input: string }
  builderPill(): { draws: number } | undefined
}
declare const window: { __tether: Hooks }
interface Rect { x: number; y: number; width: number; height: number }
declare const document: {
  querySelector(s: string): { getBoundingClientRect(): Rect } | null
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-boards-${process.pid}`
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const SHOTS = process.env.BOARDS_SHOTS

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.setViewportSize({ width: 1400, height: 900 })
  return { app, page }
}

/** The boards of the visible desk, in DOM order: their rect and classes. */
async function boards(page: Page): Promise<{ rect: Rect; cls: string }[]> {
  // The rect of each board as seen: its group clipped by its frame's card (a collapsed frame's dockview keeps its least size inside).
  return page.evaluate(() => Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll('#dock .desk .dv-groupview')).map(g => {
    const r = g.getBoundingClientRect()
    const c = g.closest('.frame-dock')!.getBoundingClientRect()
    const x = Math.max(r.x, c.x), y = Math.max(r.y, c.y), w = Math.min(r.right, c.right) - x, h = Math.min(r.bottom, c.bottom) - y
    return { rect: { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }, cls: g.className }
  }).filter(b => b.rect.width > 2 && b.rect.height > 2))
}

const nth = (i: number, sel: string): string => `:nth-match(.dv-groupview:visible, ${i + 1}) ${sel}`
const run = async (page: Page, id: string): Promise<void> => { assert.equal(await page.evaluate(id => window.__tether.runCommand(id), id), 'ran', id) }
/** The page the test drives (set once launched). */
let current: Page | undefined
/** Waits until the boards hold still: the same rects in four readings 200 ms apart (a hidden window lays out late) (the grids lay out over frames). */
async function settle(): Promise<void> {
  let prev = ''
  let same = 0
  for (let i = 0; i < 40 && same < 3; i++) {
    await sleep(200)
    const now = JSON.stringify(await boards(current!))
    same = now === prev ? same + 1 : 0
    prev = now
  }
}
const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }

test('boards: collapse, rail, maximize and restore, saved collapsed, never maximized', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-boards-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser'] } }))
  // The person's shortcuts: a key for maximizing, and a plain Esc for collapsing that must be ignored.
  writeFileSync(join(home, 'keybindings.json'), JSON.stringify([{ key: 'ctrl+alt+m', command: 'frame.toggle-maximize' }, { key: 'escape', command: 'frame.toggle-collapse' }]))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    current = page
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    // A row of two frames (A | B) over a frame C as wide as the desk: the desk's grid is a column of [row(A, B), C].
    await run(page, 'frame.new-empty.right')
    await settle()
    await run(page, 'frame.new-empty.right')
    await settle()
    await run(page, 'frame.new-empty.below')
    await settle()
    // A new frame's dockview takes its size late in a hidden window: wait for the three cards laid out.
    await page.waitForFunction(() => Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll('#dock .desk .dv-groupview')).filter(g => g.getBoundingClientRect().height > 200).length === 3, undefined, { timeout: 10_000 })
    await settle()
    const start = await boards(page)
    console.log('start', JSON.stringify(start.map(b => b.rect)))
    assert.equal(start.length, 3, 'three boards')
    const [A, B, C] = [0, 1, 2]
    await shot(page, '0-start')

    // 1. Collapse C: it keeps its strip, the row above takes the room.
    const stats0 = await page.evaluate(() => window.__tether.boardStats())
    await page.click(nth(C, '[data-action="board-collapse"]'))
    await settle()
    const stats1 = await page.evaluate(() => window.__tether.boardStats())
    let b = await boards(page)
    console.log('collapsed', JSON.stringify(b.map(x => [x.rect, x.cls.includes('board-collapsed')])))
    assert.ok(b[C]!.cls.includes('board-collapsed'), 'the board is collapsed')
    assert.ok(b[C]!.rect.height <= 36, `only its strip shows (${b[C]!.rect.height})`)
    assert.ok(b[A]!.rect.height > start[A]!.rect.height + start[C]!.rect.height - 60, 'the row above took the room')
    assert.equal(stats1.passes - stats0.passes, 1, 'one pass for the gesture')
    await shot(page, '1-collapsed')
    // Open it again: the size it had.
    await page.click(nth(C, '[data-action="board-collapse"]'))
    await settle()
    b = await boards(page)
    assert.ok(!b[C]!.cls.includes('board-collapsed'))
    assert.ok(Math.abs(b[C]!.rect.height - start[C]!.rect.height) <= 2, `back to its size (${b[C]!.rect.height} vs ${start[C]!.rect.height})`)

    // 2. B alone in its column: collapsed it is a rail, and A takes the width.
    await page.click(nth(B, '[data-action="board-collapse"]'))
    await settle()
    b = await boards(page)
    console.log('rail', JSON.stringify(b.map(x => [x.rect, x.cls])))
    assert.ok(b[B]!.cls.includes('board-rail'), 'B is a rail')
    assert.ok(b[B]!.rect.width <= 40, `a narrow rail (${b[B]!.rect.width})`)
    assert.ok(b[A]!.rect.width > start[A]!.rect.width + start[B]!.rect.width - 80, 'A took the width')
    const railTab = await page.evaluate(() => { const r = document.querySelector('.dv-groupview.board-rail .dv-tab.dv-active-tab')!.getBoundingClientRect(); return { x: r.x, width: r.width, height: r.height } })
    assert.ok(railTab.x >= b[B]!.rect.x - 1 && railTab.x + railTab.width <= b[B]!.rect.x + b[B]!.rect.width + 1 && railTab.height > railTab.width, `the active tab stands up inside the rail (${JSON.stringify(railTab)})`)
    await shot(page, '2-rail')
    // A too: never every column of the row a rail; both keep their width and draw only their strip.
    await page.click(nth(A, '[data-action="board-collapse"]'))
    await settle()
    b = await boards(page)
    assert.ok(!b.some(x => x.cls.includes('board-rail')), 'no rail when every column is collapsed')
    assert.ok(b[A]!.cls.includes('board-stuck') && b[A]!.rect.height <= 36, `A draws only its strip (${b[A]!.rect.height})`)
    await shot(page, '3-all-collapsed')
    // A opens again (its pin); B is a rail again, and a click on the rail opens B.
    await page.click(nth(A, '[data-action="board-collapse"]'))
    await settle()
    b = await boards(page)
    assert.ok(b[B]!.cls.includes('board-rail'))
    await page.mouse.click(b[B]!.rect.x + b[B]!.rect.width / 2, b[B]!.rect.y + 60)
    await settle()
    b = await boards(page)
    assert.ok(!b[B]!.cls.includes('board-rail') && !b[B]!.cls.includes('board-collapsed'), 'the rail opened B')
    assert.ok(Math.abs(b[B]!.rect.width - start[B]!.rect.width) <= 2, `B back to its width (${b[B]!.rect.width} vs ${start[B]!.rect.width})`)
    // C collapsed for the rest: the maximize must bring it back collapsed.
    await page.click(nth(C, '[data-action="board-collapse"]'))
    await settle()

    // 4. Saved collapsed (never as a new size of its own) and back after a reload.
    await sleep(1500)
    const saved = await page.evaluate(() => window.__tether.layout())
    const desk = saved.desks.find(d => d.collapsed)
    assert.ok(desk && desk.collapsed!.length === 1, `one collapsed board saved (${JSON.stringify(saved.desks.map(d => d.collapsed))})`)

    // 3. Maximize the left board; the desk comes back as it was (the collapsed board too) by the pin and a double click; Esc leaves it alone.
    const before = await boards(page)
    await page.click(nth(0, '[data-action="board-maximize"]'))
    await settle()
    b = await boards(page)
    console.log('max', JSON.stringify(b.map(x => [x.rect, x.cls])))
    assert.equal(b.length, 1, 'alone on the desk')
    assert.ok(b[0]!.cls.includes('board-max'))
    assert.ok(b[0]!.rect.width > before[0]!.rect.width + 100)
    const whileMax = await page.evaluate(() => window.__tether.layout())
    assert.ok(!JSON.stringify(whileMax).includes('maximizedNode'), 'a maximized board is never saved')
    await shot(page, '4-max')
    await page.click(nth(0, '[data-action="board-maximize"]'))
    await settle()
    assert.deepEqual((await boards(page)).map(x => x.rect), before.map(x => x.rect), 'the restore pin brings every size back')
    // A double click on the strip's empty space maximizes; Esc (outside a terminal too) leaves it maximized; a double
    // click again restores.
    const voidAt = await page.evaluate(() => { const r = document.querySelector('.dv-groupview .dv-void-container')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await page.mouse.dblclick(voidAt.x, voidAt.y)
    await settle()
    assert.equal((await boards(page)).length, 1, 'a double click on the empty space maximizes')
    await page.locator('body').press('Escape')
    await settle()
    assert.equal((await boards(page)).length, 1, 'Esc never restores the desk (it belongs to the agent)')
    const voidMax = await page.evaluate(() => { const r = document.querySelector('.dv-groupview.board-max .dv-void-container')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await page.mouse.dblclick(voidMax.x, voidMax.y)
    await settle()
    assert.deepEqual((await boards(page)).map(x => x.rect), before.map(x => x.rect), 'and again restores')

    // 3b. The palette lists both; the person's key maximizes and restores; her plain Esc binds nothing.
    const table = await page.evaluate(() => window.__tether.keyTable())
    assert.ok(table.some(b => b.command === 'frame.toggle-maximize' && b.keys === 'ctrl+alt+m' && b.source === 'user'), 'her key is in the table')
    assert.ok(!table.some(b => b.keys === 'escape'), `no plain Esc in the table (${JSON.stringify(table.filter(b => b.keys.includes('escape')))})`)
    await run(page, 'palette.show')
    await page.waitForFunction(() => window.__tether.palette().open)
    await page.keyboard.type('quadro')
    await page.waitForFunction(() => { const s = window.__tether.palette().shown; return s.includes('frame.toggle-collapse') && s.includes('frame.toggle-maximize') })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.__tether.palette().open)
    await page.click(nth(0, '.dv-tab'))
    await page.keyboard.press('Control+Alt+KeyM')
    await settle()
    assert.equal((await boards(page)).length, 1, 'Ctrl+Alt+M (her key) maximizes')
    await page.keyboard.press('Control+Alt+KeyM')
    await settle()
    assert.deepEqual((await boards(page)).map(x => x.rect), before.map(x => x.rect), 'and again restores')

    // 5. The "⋯" leads with the board's two rows.
    await page.click(nth(0, '[data-action="pane-menu"]'))
    await page.waitForSelector('#ctx-menu')
    const rows = await page.locator('#ctx-menu li:not(.sep):not(.hd)').allInnerTexts()
    console.log('menu', JSON.stringify(rows.slice(0, 4)))
    assert.match(rows[0] ?? '', /Recolher quadro/)
    assert.match(rows[1] ?? '', /Maximizar quadro/)
    await page.keyboard.press('Escape')

    // A frame split in two: a group collapses inside its frame.
    await page.click(nth(0, '.dv-tab'))
    await run(page, 'pane.split-empty.pane.below')
    await settle()
    b = await boards(page)
    console.log('split', JSON.stringify(b.map(x => [x.rect, x.cls])))
    const left = b.filter(x => x.rect.x === b[0]!.rect.x && x.rect.width === b[0]!.rect.width)
    assert.equal(left.length, 2, 'the left frame holds two groups')
    await page.click(nth(0, '[data-action="board-collapse"]'))
    await settle()
    const after = (await boards(page)).filter(x => x.rect.x === b[0]!.rect.x && x.rect.width === b[0]!.rect.width)
    assert.ok(after[0]!.cls.includes('board-collapsed') && after[0]!.rect.height <= 36, `the group collapsed in its frame (${after[0]!.rect.height})`)
    assert.ok(after[1]!.rect.height > left[1]!.rect.height + 100, 'the other group took the room')
    await shot(page, '5-split')

    // Reload: the collapsed boards come back collapsed.
    await sleep(1500)
    const keys = (await page.evaluate(() => window.__tether.layout())).desks.flatMap(d => d.collapsed ?? [])
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await sleep(1500)
    await settle()
    const back = await boards(page)
    console.log('reloaded', JSON.stringify(back.map(x => [x.rect, x.cls])), keys)
    assert.equal(back.filter(x => x.cls.includes('board-collapsed') || x.cls.includes('board-rail')).length, keys.length, 'collapsed again after a reload')
    await shot(page, '6-reloaded')

    // The separator: a thin rule right before the board's pair, the "⋯" after it.
    const tail = await page.locator('.dv-groupview:not(.board-rail) .tab-actions .action-bar').first().evaluate(bar =>
      Array.from(bar.children).slice(-4).map(e => e.className.split(' ').find(c => c.startsWith('board-')) ?? e.className))
    console.log('strip tail', JSON.stringify(tail))
    assert.deepEqual(tail.slice(0, 3), ['board-sep', 'board-pin', 'board-pin'], 'rule, collapse, maximize')
    if (SHOTS) await page.locator('.dv-groupview:not(.board-rail) .dv-tabs-and-actions-container').first().screenshot({ path: join(SHOTS, '7-separator.png') })

    // 6. The builder's pill: only in the mode; a click on a block collapses or expands that board; a double click leaves
    //    the mode with that board in focus; "Concluir" leaves; out of the mode it does not exist.
    assert.equal(await page.locator('.builder-pill').count(), 0, 'no pill out of the mode')
    assert.equal(await page.evaluate(() => window.__tether.builderPill()), undefined)
    await run(page, 'desk.builder')
    await page.waitForSelector('.builder-pill .bp-block')
    await settle()
    const seen = await boards(page)
    const blocks = page.locator('.builder-pill .bp-block')
    assert.equal(await blocks.count(), seen.length, 'one block per board as seen')
    const collapsedNow = seen.filter(x => x.cls.includes('board-collapsed') || x.cls.includes('board-rail')).length
    assert.equal(await page.locator('.builder-pill .bp-count').innerText(), `${seen.length} quadros${collapsedNow ? ` · ${collapsedNow} ${collapsedNow === 1 ? 'recolhido' : 'recolhidos'}` : ''}`)
    await shot(page, '8-pill')
    if (SHOTS) await page.locator('.builder-pill').screenshot({ path: join(SHOTS, '8-pill-close.png') })
    // A click on an open board's block collapses it (after the double-click wait), and again expands it.
    const openAt = seen.findIndex(x => !x.cls.includes('board-collapsed') && !x.cls.includes('board-rail'))
    await blocks.nth(openAt).click()
    await page.waitForFunction(n => (document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll('#dock .desk .dv-groupview.board-collapsed, #dock .desk .dv-groupview.board-rail').length === n, collapsedNow + 1)
    await settle()
    assert.match(await page.locator('.builder-pill .bp-count').innerText(), new RegExp(`· ${collapsedNow + 1} recolhido`), 'the count follows')
    await shot(page, '9-pill-collapsed')
    await page.locator('.builder-pill .bp-block').nth(openAt).click()
    await page.waitForFunction(n => (document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll('#dock .desk .dv-groupview.board-collapsed, #dock .desk .dv-groupview.board-rail').length === n, collapsedNow)
    await settle()
    // A double click leaves the mode with that board in focus, and collapses nothing.
    await page.locator('.builder-pill .bp-block').nth(openAt).dblclick()
    await page.waitForFunction(() => !(document as unknown as { body: HTMLElement }).body.dataset.builder)
    await sleep(400)
    assert.equal(await page.locator('.builder-pill').count(), 0, 'the pill leaves with the mode')
    assert.equal(await page.evaluate(() => window.__tether.builderPill()), undefined)
    assert.equal(await page.locator('#dock .desk .dv-groupview.board-collapsed, #dock .desk .dv-groupview.board-rail').count(), collapsedNow, 'the double click collapsed nothing')
    // "Concluir" leaves too.
    await run(page, 'desk.builder')
    await page.click('.builder-pill .bp-done')
    await page.waitForFunction(() => !(document as unknown as { body: HTMLElement }).body.dataset.builder)
    assert.equal(await page.locator('.builder-pill').count(), 0)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
