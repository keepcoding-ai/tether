// E2E of phase D (the drawer), with shells only (hidden window, private home/pipe, real tetherd, CLAUDE* stripped):
//   1. Ctrl+` opens the drawer (a popup desk over the desk the person is on); "Terminal rápido na gaveta" opens a shell in
//      the folder of the pane it came from; the desk below is inert and the shell has the keyboard; Ctrl+` closes it and the
//      focus goes back to the pane;
//   2. a shell in the closed drawer keeps printing (same PID, same size: nothing resized);
//   3. the Esc rule: one Esc on the chrome closes; in a shell at its prompt only a double Esc closes; on the
//      alternate screen (vim) never; a dialog's Esc is the dialog's;
//   4. clicking inside does not close it; opening mounts no desk; its header's "‹ <desk>" closes it;
//   5. moving work: pane desk → drawer → current desk by the tab's "Mover…" (same PID, screen kept), a whole
//      frame by the app's hooks, and the drawer is the same one from every desk;
//   6. attention of a drawer pane shows on the toolbar button (.drawer-badge); the tray's "Abrir gaveta" opens it;
//   7. window kill + relaunch: the drawer's panes come back in the drawer (closed), same PIDs, output flowing;
//   8. the empty state (last pane leaves): the "Nenhum painel aberto" placeholder shows (a shell is born only by the
//      person's act: 1d4eb1b4), "Terminal rápido na gaveta" opens one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type DrawerInfo = { open: boolean; panes: string[]; frames: string[]; attention: { done: number; waiting: number } }
type Hooks = {
  panelIds(): string[]
  slots(): SlotState[]
  text(id: string): string
  connection(): { connected: boolean; pid?: number } | undefined
  activeDesk(): string
  desks(): { id: string }[]
  deskOf(slotId: string): string | undefined
  switchDesk(id: string): void
  applyState(slot: SlotState): void
  inject(slotId: string, data: string): void
  drawer(): DrawerInfo
  inDrawer(slotId: string): boolean
  moveFrameToDrawer(slotId: string): void
  moveFrameFromDrawer(slotId: string): void
  runCommand(id: string): Promise<string>
  layout(): { drawer: { frames: { views: Record<string, { panels: Record<string, unknown> }> } } | null }
}
type Doc = {
  querySelectorAll(selector: string): { length: number }
  querySelector(selector: string): { clientWidth: number; clientHeight: number; hasAttribute(n: string): boolean; getAttribute(n: string): string | null; textContent: string | null; hidden: boolean } | null
  activeElement: { closest(selector: string): { getAttribute(n: string): string | null } | null; id: string } | null
}
declare const window: { __tether: Hooks; tether: { notice(n: unknown): void }; getComputedStyle(el: unknown): { visibility: string; opacity: string } }
declare const document: Doc
type TrayHook = { command(id: string): void; model(): { items: { kind: string; id?: string; label?: string }[] } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-drawer-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

const h = {
  drawer: (page: Page) => page.evaluate(() => window.__tether.drawer()),
  /** The panes of the person's desks: the drawer is a desk too (panelIds lists every desk's), its panes are `drawer()`'s. */
  ids: (page: Page) => page.evaluate(() => { const inDrawer = window.__tether.drawer().panes; return window.__tether.panelIds().filter(id => !inDrawer.includes(id)) }),
  slots: (page: Page) => page.evaluate(() => window.__tether.slots()),
  text: (page: Page, id: string) => page.evaluate(id => window.__tether.text(id), id),
  daemonPid: async (page: Page) => (await page.evaluate(() => window.__tether.connection()))?.pid,
  /** The pane whose terminal has the keyboard. */
  focused: (page: Page) => page.evaluate(() => document.activeElement?.closest('.panel')?.getAttribute('data-slot-id') ?? null),
  sizeOf: (page: Page, id: string) => page.evaluate(id => { const el = document.querySelector(`.panel[data-slot-id="${id}"] .panel-term`); return el ? [el.clientWidth, el.clientHeight] : undefined }, id),
  visibility: (page: Page, selector: string) => page.evaluate(sel => { const el = document.querySelector(sel); return el ? window.getComputedStyle(el).visibility : 'missing' }, selector),
  inert: (page: Page, selector: string) => page.evaluate(sel => document.querySelector(sel)?.hasAttribute('inert') ?? false, selector),
}

/** The drawer's layer: a popup desk (special-desk-rules.ts), mounted once and hidden between openings. */
const DRAWER_LAYER = '.desk-layer.popup[data-desk="drawer"]'

async function quickShell(page: Page): Promise<void> {
  await page.evaluate(() => window.__tether.runCommand('drawer.quick-terminal'))
}

async function waitDrawer(page: Page, open: boolean): Promise<void> {
  await page.waitForFunction(open => window.__tether.drawer().open === open, open)
  // The panel is on screen only while open (the slide takes 200 ms; the visibility flips at its end when closing).
  await page.waitForFunction(([open]) => (window.getComputedStyle(document.querySelector('.desk-layer.popup[data-desk="drawer"]')).visibility === 'visible') === open, [open] as const)
}

async function pidsOf(page: Page, ids: string[]): Promise<Record<string, number>> {
  await page.waitForFunction(ids => ids.every(id => { const s = window.__tether.slots().find(x => x.slotId === id); return s?.status === 'running' && typeof s.pid === 'number' }), ids, { timeout: 20_000 })
  const out: Record<string, number> = {}
  for (const s of await h.slots(page)) if (ids.includes(s.slotId)) out[s.slotId] = s.pid!
  return out
}

/** A PowerShell in the visible desk through the chooser (drawer closed); returns its pane id. */
async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await h.ids(page)
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id=\"powershell\"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => { const inDrawer = window.__tether.drawer().panes; return window.__tether.panelIds().filter(id => !inDrawer.includes(id)).length === n }, before.length + 1)
  const added = (await h.ids(page)).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}

async function typeInto(page: Page, id: string, text: string): Promise<void> {
  await page.evaluate(([id, data]) => window.tether.notice({ t: 'input', slotId: id, data }), [id, text] as const)
}

async function openDrawer(page: Page): Promise<void> {
  await page.keyboard.press('Control+Backquote')
  await waitDrawer(page, true)
}

async function closeDrawerByShortcut(page: Page): Promise<void> {
  await page.keyboard.press('Control+Backquote')
  await waitDrawer(page, false)
}

/** Waits for the keyboard to be in `slotId`'s terminal (focus moves a frame after the drawer opens). */
async function expectFocus(page: Page, slotId: string, timeout?: number): Promise<void> {
  await page.waitForFunction(id => document.activeElement?.closest('.panel')?.getAttribute('data-slot-id') === id, slotId, timeout !== undefined ? { timeout } : {})
}

test('drawer: toggle, quick shell, output while closed, Esc rule, backdrop, moves, tray, relaunch', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-drawer-'))
  // The computer extension registers a real system-wide shortcut (Ctrl+Alt+Esc): off, or the test takes it from the person.
  // The browser extension adds a system desk and a left pad of its own (its own E2E); this one counts without them.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser', 'computer'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await h.daemonPid(page))!
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // ---- 1. toggle, quick shell, focus ----
    console.log('step 1')
    assert.deepEqual(await h.drawer(page), { open: false, panes: [], frames: ['frame-1'], attention: { done: 0, waiting: 0 } })
    assert.equal(await h.visibility(page, DRAWER_LAYER), 'hidden')
    assert.equal(await h.inert(page, DRAWER_LAYER), true, 'a closed drawer takes no focus and no clicks')
    const a = await createShell(page, root)
    await pidsOf(page, [a])
    await page.locator(`.panel[data-slot-id="${a}"] .panel-term`).click()
    await expectFocus(page, a)

    const desk0 = await page.evaluate(() => window.__tether.activeDesk())
    await openDrawer(page)
    assert.equal(await h.inert(page, `.desk-layer[data-desk="${desk0}"]`), true, 'the desk below is inert while it is open')
    await page.waitForFunction(() => window.__tether.drawer().open)
    await sleep(500)
    assert.equal((await h.drawer(page)).panes.length, 0, 'an empty drawer shows the placeholder: no shell is born alone')
    assert.equal(await page.locator(`${DRAWER_LAYER} .empty-desk`).count(), 1)
    await quickShell(page)
    await page.waitForFunction(() => window.__tether.drawer().panes.length === 1)
    const [d] = (await h.drawer(page)).panes as [string]
    const dSlot = (await h.slots(page)).find(s => s.slotId === d)!
    assert.equal(dSlot.kind, 'shell', 'the quick shell is a shell')
    assert.equal(dSlot.cwd.toLowerCase(), root.toLowerCase(), 'in the folder of the pane it came from')
    const pids = await pidsOf(page, [a, d])
    await expectFocus(page, d)
    await sleep(800)
    assert.equal((await h.drawer(page)).panes.length, 1, 'one quick shell, not more')
    assert.deepEqual(await h.ids(page), [a], 'the desk still holds only its own pane')
    // the popup: a frame over the desk below, with the slim header "‹ <desk below> · <name> · key"
    const frame = await page.locator(DRAWER_LAYER).evaluate(el => { const r = (el as unknown as { getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } }).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom } })
    const vp = await page.evaluate(() => ({ w: (window as unknown as { innerWidth: number }).innerWidth, h: (window as unknown as { innerHeight: number }).innerHeight }))
    assert.ok(frame.left > 0 && frame.top > 0 && frame.right < vp.w && frame.bottom < vp.h, 'the frame sits inside the window')
    assert.match((await page.locator(`${DRAWER_LAYER} .popup-head`).textContent())!, /^‹ .*Gaveta 1/, 'the header says the way back and the name')
    assert.equal(await page.locator('#btn-drawer[aria-pressed="true"]').count(), 1, 'the ⚡ is pressed')
    assert.equal(await page.locator(`${DRAWER_LAYER} .empty-desk`).count(), 0, 'a shell is in: no placeholder')
    await page.screenshot({ path: join(artifacts, 'drawer-open.png') })
    const sizeOpen = await h.sizeOf(page, d)
    await typeInto(page, d, 'Write-Host marca-gaveta\r')
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-gaveta'), d)

    // ---- 2. closed: output keeps flowing, nothing resized, the focus goes back ----
    console.log('step 2')
    await typeInto(page, d, '1..40 | % { Write-Host "gaveta-tick-$_"; Start-Sleep -Milliseconds 150 }\r')
    await closeDrawerByShortcut(page)
    await expectFocus(page, a)
    assert.equal(await h.inert(page, `.desk-layer[data-desk="${desk0}"]`), false)
    assert.equal(await h.visibility(page, DRAWER_LAYER), 'hidden')
    // A hidden terminal receives no output (performance.hiddenPanes, on by default): the shell keeps running and the missing
    // output is delivered, complete and in order, when the drawer is shown again (as for a hidden desk, app.desks).
    await sleep(8_000) // the loop runs ~6 s
    assert.deepEqual(await h.sizeOf(page, d), sizeOpen, 'the closed drawer keeps its pane size (no resize sent to the shell)')
    assert.equal((await pidsOf(page, [d]))[d], pids[d], 'same shell')
    await page.screenshot({ path: join(artifacts, 'drawer-closed.png') })
    await openDrawer(page)
    await page.waitForFunction(id => window.__tether.text(id).includes('gaveta-tick-40'), d, { timeout: 30_000 })
    const shown = await h.text(page, d)
    assert.ok(shown.includes('gaveta-tick-2') && shown.indexOf('gaveta-tick-2') < shown.lastIndexOf('gaveta-tick-40'), 'the output arrives from the start, in order')
    await closeDrawerByShortcut(page)
    await expectFocus(page, a)

    // ---- 3. the Esc rule ----
    console.log('step 3')
    await openDrawer(page)
    await expectFocus(page, d)
    await page.keyboard.press('Escape')
    await sleep(150)
    assert.equal((await h.drawer(page)).open, true, 'one Esc in a shell goes to the shell')
    await sleep(800) // the window of a double Esc passes
    await page.keyboard.press('Escape')
    await sleep(150)
    assert.equal((await h.drawer(page)).open, true, 'two Esc too far apart are two first ones')
    await sleep(800)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await waitDrawer(page, false)
    await expectFocus(page, a)
    // a program on the alternate screen (vim, less) keeps every Esc
    await openDrawer(page)
    await expectFocus(page, d)
    await page.evaluate(id => window.__tether.inject(id, '\x1b[?1049h'), d)
    await sleep(800)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await sleep(300)
    assert.equal((await h.drawer(page)).open, true, 'on the alternate screen Esc is the program\'s')
    await page.evaluate(id => window.__tether.inject(id, '\x1b[?1049l'), d)
    await sleep(800)
    // a menu's Esc is the menu's (the context menu of the drawer's tab)
    await page.locator(`${DRAWER_LAYER} .tether-tab`).first().click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelectorAll('#ctx-menu').length === 0)
    assert.equal((await h.drawer(page)).open, true, 'Esc closed the menu, not the drawer')
    // on the chrome one Esc is enough
    await page.focus(`${DRAWER_LAYER} .popup-back`)
    await page.keyboard.press('Escape')
    await waitDrawer(page, false)
    await expectFocus(page, a)

    // ---- 4. the header's way back; opening mounts no desk ----
    console.log('step 4')
    await openDrawer(page)
    const desk1 = desk0 // the desk the person is on (the open popup is the active one while it is up)
    // Every mounted desk: the one the person has and the system desks the active extensions declare (the Regency's, when it is on), which are always there.
    const layers = (): Promise<(string | null)[]> => page.locator('.desk-layer').evaluateAll(els => els.map(e => e.getAttribute('data-desk')))
    const layersBefore = await layers()
    assert.deepEqual(await page.evaluate(() => window.__tether.desks().map(d => d.id)), [desk1], 'the person has one desk')
    // The popup is not modal (the toolbar stays live over it, the desk below is only inert): a desk shortcut is the person's
    // act and leaves it (special-desk-rules.ts), so this step does not press one; it checks that opening changed no desk.
    assert.deepEqual([await page.evaluate(() => window.__tether.activeDesk()), await layers()], ['drawer', layersBefore], 'opening mounted or switched no desk')
    await page.locator(`${DRAWER_LAYER} .panel-term`).first().click() // inside the panel
    await sleep(300)
    assert.equal((await h.drawer(page)).open, true, 'a click inside does not close it')
    await page.click(`${DRAWER_LAYER} .popup-back`)
    await waitDrawer(page, false)
    await expectFocus(page, a)

    // ---- 5. moving work ----
    console.log('step 5')
    const b = await createShell(page, root)
    const bPid = (await pidsOf(page, [b]))[b]!
    await typeInto(page, b, 'Write-Host marca-b\r')
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-b'), b)
    await page.locator(`.panel[data-slot-id="${b}"]`).first().waitFor()
    await page.locator(`.desk-layer[data-desk="${desk1}"] .tether-tab`).nth(1).click({ button: 'right' })
    await page.click('#ctx-menu li:has-text("Mover…")')
    await page.waitForSelector('dialog.move[open]')
    await page.click('dialog.move .mv-row[data-scope="drawer"]:not(.f)')
    await page.click('dialog.move .oz.right')
    await page.click('#mv-go')
    await page.waitForFunction(id => window.__tether.drawer().panes.includes(id), b)
    assert.ok(!(await h.ids(page)).includes(b), 'a pane is in one place only')
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-b'), b) // the new terminal got the scrollback
    assert.equal((await pidsOf(page, [b]))[b], bPid, 'moving never touches the process')
    // the drawer is the same from every desk
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() !== 'desk-1')
    const here = await page.evaluate(() => window.__tether.activeDesk()) // the desk below the drawer, once it is open
    await openDrawer(page)
    assert.deepEqual([...(await h.drawer(page)).panes].sort(), [d, b].sort(), 'the same drawer from desk 2')
    await page.locator(`${DRAWER_LAYER} .tether-tab`).nth(1).click({ button: 'right' }) // b: the second tab
    const items = await page.locator('#ctx-menu li').allTextContents()
    assert.ok(items.some(t => t.includes('Mover…')), 'the drawer\'s tab offers the way out')
    await page.keyboard.press('Escape') // closes the menu only
    await page.waitForFunction(() => document.querySelectorAll('#ctx-menu').length === 0)
    assert.equal((await h.drawer(page)).open, true)
    await page.locator(`${DRAWER_LAYER} .tether-tab`).nth(1).click({ button: 'right' })
    await page.click('#ctx-menu li:has-text("Mover…")')
    await page.waitForSelector('dialog.move[open]')
    await page.click(`dialog.move .mv-row[data-scope="${here}"]:not(.f)`)
    await page.click('dialog.move .oz.right')
    await page.click('#mv-go')
    // The popup stays up over the desk it was opened on (no longer closed by the move: adb571f7); the pane is on that desk below.
    await page.waitForFunction(id => !window.__tether.drawer().panes.includes(id), b)
    assert.equal((await h.drawer(page)).open, true, 'the move does not close the popup')
    await closeDrawerByShortcut(page)
    assert.equal(await page.evaluate(id => window.__tether.deskOf(id), b), here, 'it lands on the desk the user is on')
    assert.ok(!(await h.drawer(page)).panes.includes(b))
    assert.equal((await pidsOf(page, [b]))[b], bPid)
    // a whole frame, by the hooks (desk 2 holds only b's frame)
    await page.evaluate(id => window.__tether.moveFrameToDrawer(id), b)
    await page.waitForFunction(id => window.__tether.inDrawer(id), b)
    // Desk 2 was born blank (its "Abrir algo aqui" pane stays: the frame moved in beside it, nothing filled it).
    assert.deepEqual((await h.ids(page)).filter(id => !id.startsWith('empty:')), [a], 'desk 2 has no pane of its own now: only desk 1 holds one')
    await page.evaluate(id => window.__tether.moveFrameFromDrawer(id), b)
    await page.waitForFunction(id => !window.__tether.inDrawer(id), b)
    assert.equal((await pidsOf(page, [b]))[b], bPid)
    await page.waitForFunction(() => window.__tether.drawer().open === false)

    // ---- 6. attention on the button, and the tray ----
    console.log('step 6')
    const dState = (await h.slots(page)).find(s => s.slotId === d)!
    await page.evaluate(s => window.__tether.applyState(s), { ...dState, attention: 'done' } as SlotState)
    await page.waitForFunction(() => { const b = document.querySelector('#btn-drawer .drawer-badge'); return !!b && !b.hidden && b.textContent === '1' && b.getAttribute('class')!.includes('done') })
    assert.deepEqual((await h.drawer(page)).attention, { done: 1, waiting: 0 })
    // The count is the desks' badge (same component), not text in the label.
    // The ⚡ shows the drawer's number in its own span; the button itself carries no loose text beside it.
    assert.equal(await page.locator('#btn-drawer .sel').textContent(), '1')
    assert.equal(await page.locator('#btn-drawer').evaluate(el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()), '', 'the count is not text in the label')
    assert.equal(await page.locator('#btn-drawer .drawer-badge').evaluate(el => el.classList.contains('cnt') && el.classList.contains('desk-badge')), true)
    if (process.env.TETHER_SHOT_BADGE) await page.screenshot({ path: process.env.TETHER_SHOT_BADGE, clip: { x: 0, y: 0, width: 1200, height: 60 } })
    await page.evaluate(s => window.__tether.applyState(s), { ...dState, attention: 'waiting' } as SlotState)
    await page.waitForFunction(() => document.querySelector('#btn-drawer .drawer-badge')!.getAttribute('class')!.includes('waiting'))
    await page.evaluate(s => window.__tether.applyState(s), { ...dState, attention: undefined } as SlotState)
    await page.waitForFunction(() => document.querySelector('#btn-drawer .drawer-badge')!.hidden)
    type G = { __tetherTray: TrayHook }
    const model = await app.evaluate(() => (globalThis as unknown as G).__tetherTray.model())
    assert.ok(model.items.some(i => i.kind === 'command' && i.id === 'open-drawer' && i.label === 'Abrir gaveta'), 'the tray has "Abrir gaveta"')
    await app.evaluate(() => { (globalThis as unknown as G).__tetherTray.command('open-drawer') })
    await waitDrawer(page, true)
    await closeDrawerByShortcut(page)
    await page.click('#btn-drawer')
    await waitDrawer(page, true)
    await page.click(`${DRAWER_LAYER} .popup-back`)
    await waitDrawer(page, false)
    // the ⚡ closes it too, and the keyboard goes back to the pane it came from
    await page.waitForFunction(() => window.__tether.drawer().open === false)
    // The keyboard comes back a frame after the close (focusActivePane): b, the pane of the desk below.
    await expectFocus(page, b, 2_000)
    const before = await h.focused(page)
    assert.equal(before, b, 'the keyboard is back in the pane of the desk below')
    await page.click('#btn-drawer')
    await waitDrawer(page, true)
    await page.click('#btn-drawer')
    await waitDrawer(page, false)
    await expectFocus(page, before!)

    // ---- 7. relaunch ----
    console.log('step 7')
    await typeInto(page, d, 'Write-Host marca-antes-do-kill\r')
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-antes-do-kill'), d)
    await sleep(800) // debounced save
    const saved = JSON.parse(readFileSync(join(home, 'layout.json'), 'utf8')) as { drawer: { frames: { views: Record<string, { panels: Record<string, unknown> }> } } | null }
    assert.deepEqual(Object.values(saved.drawer!.frames.views).flatMap(v => Object.keys(v.panels)), [d], 'the layout file keeps the drawer\'s pane')
    const deskPanes = await h.ids(page)
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home))
    assert.equal(await h.daemonPid(page), daemonPid, 'same tetherd')
    await page.waitForFunction(id => window.__tether.drawer().panes.includes(id), d)
    assert.deepEqual(await h.drawer(page).then(x => [x.open, x.panes]), [false, [d]], 'back in the drawer, which starts closed')
    assert.deepEqual(await h.ids(page), deskPanes, 'the desks are as they were')
    assert.deepEqual(await pidsOf(page, [a, b, d]), { ...pids, [b]: bPid }, 'same PIDs through the window kill')
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-antes-do-kill'), d)
    await typeInto(page, d, 'Write-Host marca-depois\r') // closed: the pane is attached and receives
    await page.waitForFunction(id => window.__tether.text(id).includes('marca-depois'), d)
    await openDrawer(page)
    await expectFocus(page, d)
    await closeDrawerByShortcut(page)

    // ---- 8. the empty state ----
    console.log('step 8')
    await openDrawer(page)
    await expectFocus(page, d)
    await page.locator(`${DRAWER_LAYER} .tether-tab`).first().hover()
    await page.locator(`${DRAWER_LAYER} .tether-tab .close`).first().click()
    await page.locator('dialog[open] button.choice[data-choice="detach"]').click()
    await page.waitForFunction(() => window.__tether.drawer().panes.length === 0)
    await page.waitForSelector(`${DRAWER_LAYER} .empty-desk`)
    assert.equal((await h.drawer(page)).open, true, 'closing the last pane does not close the drawer')
    assert.match((await page.locator(`${DRAWER_LAYER} .empty-desk`).textContent())!, /Nenhum painel aberto/)
    await page.screenshot({ path: join(artifacts, 'drawer-empty.png') })
    await quickShell(page)
    await page.waitForFunction(() => window.__tether.drawer().panes.length === 1)
    assert.equal(await page.locator(`${DRAWER_LAYER} .empty-desk`).count(), 0, 'the placeholder is gone with a pane in')
    await page.keyboard.press('Control+Backquote')
    await waitDrawer(page, false)
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
