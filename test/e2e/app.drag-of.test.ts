// E2E of the drag of a pane that may not exist yet (TetherUi `panes.beginDragOf`), from a row of the door probe (hidden window,
// private home, pipe and user dir, an in-process tetherd, one shell). The pane is a process's, of a process that does not
// exist: it needs no slot and starts nothing. Real mouse drags (HTML5 drag and drop through Chromium):
//   1. Esc in the middle of the drag: no pane, and the drag of a tab right after is that tab's;
//   2. dropped on the right side of a pane: it is born there, in a group of its own;
//   3. dragged again from the row: the same single pane moves;
//   4. another one dropped on a desk's name: it is born in that desk, with no "Mover…", and the person stays where she is;
//      dragged to a name once it exists, it opens "Mover…"; the same on every ⚡ the capsule shows and on the Browser's pill,
//      where "Mover…" (tried on one ⚡ and on the Browser) shows that desk alone;
//   5. a pane kept in the desk pad, closed, after a relaunch: the row's drag takes that one out of the pad, never a second.
//   6. a pane only the saved layout knows, its pad's frame never mounted in this run, in a panel pad and in a desk pad: it is
//      not live, the drag mounts its frame, and that one pane lands where it is dropped. The frames are written in layout.json
//      before the relaunch of step 5, copied from the one the app saved. The side bars mount every saved frame they can when
//      they load, so the two are of the probe's pads, which say what they show only after that (door-probe/drag-of.ts).
// Not covered: the global pad never mounted (the unit test has it).
// Run alone: node --test --test-force-exit --test-concurrency=1 test/e2e/app.drag-of.test.ts   (the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, sleep, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  ext: Record<string, Record<string, unknown>>
  panelIds(): string[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  deskOf(id: string): string | undefined
  togglePad(id: string): void
  padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[]
  layout(): unknown
}
type PadState = { frames: { views: Record<string, { panels: Record<string, unknown> }> } }
type LayoutFile = { desks: { id: string; pads?: Record<string, PadState> }[]; sidebars: { pads: Record<string, PadState> } }
declare const window: { __tether: Hooks }
declare const document: { querySelector(selector: string): { getBoundingClientRect(): { x: number; y: number; width: number; height: number } } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const DESK_PAD = 'frame-pads.desk'

async function launch(home: string, pipe: string, userDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_USER_DIR = userDir
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__tether.ext?.['door-probe']?.dragOfRow === 'function')
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

type Pt = { x: number; y: number }
const ROW = '#drag-of-row'
const tab = (id: string): string => `.tether-tab[data-slot="${id}"]`
/** The content area of the group whose tab bar holds the pane's tab. */
const groupContent = (id: string, scope = ''): string => `${scope} .dv-groupview:has(${tab(id)}) .dv-content-container`.trim()

async function point(page: Page, selector: string, fx = 0.5, fy = 0.5): Promise<Pt> {
  const r = await page.evaluate(sel => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined }, selector)
  assert.ok(r, `nothing at ${selector}`)
  return { x: r.x + r.width * fx, y: r.y + r.height * fy }
}

/** A real mouse drag; with `esc` it is cancelled over the target instead of dropped. */
async function drag(page: Page, from: Pt, to: Pt, end: 'drop' | 'esc' = 'drop'): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 8, from.y - 4, { steps: 3 })
  await page.mouse.move(to.x, to.y, { steps: 15 })
  await sleep(120)
  if (end === 'esc') await page.keyboard.press('Escape')
  await page.mouse.up()
  await sleep(250) // what a drop does runs once the drag is over
}

/** The row now stands for this pane. */
const rowOf = (page: Page, name: string): Promise<void> => page.evaluate(name => {
  (window.__tether.ext['door-probe']!.dragOfRow as (o: unknown) => void)({ id: `process:${name}`, component: 'processes-output', title: name, params: { name } })
}, name)

/** The desk of each pane with this id in the desks (a pad's are not among them). */
const places = (page: Page, id: string): Promise<(string | undefined)[]> => page.evaluate(id => window.__tether.panelIds().filter(x => x === id).map(() => window.__tether.deskOf(id)), id)
const inPad = (page: Page, id: string): Promise<boolean> => page.evaluate(id => window.__tether.padFrames().some(p => p.panes.includes(id)), id)
/** The pads with a live frame, whatever it holds. */
const mountedPads = (page: Page): Promise<string[]> => page.evaluate(() => window.__tether.padFrames().map(p => p.pad))

/**
 * Writes in layout.json, with the app gone, a frame in the panel pad of `panel` and one in the pad of `desk`, each with one
 * pane. Both are the desk pad's frame as the app saved it (holding only `process:primeira`), with the pane's name changed.
 */
function saveFrames(home: string, desk: string, panel: string, ofPanel: string, ofDesk: string): void {
  const path = join(home, 'layout.json')
  const file = JSON.parse(readFileSync(path, 'utf8')) as LayoutFile
  const entry = file.desks.find(d => d.id === desk)!
  const model = entry.pads![DESK_PAD]!
  assert.deepEqual(Object.values(model.frames.views).flatMap(v => Object.keys(v.panels)), ['process:primeira'], 'the model holds one pane')
  const named = (name: string): PadState => JSON.parse(JSON.stringify(model).replaceAll('primeira', name)) as PadState
  file.sidebars.pads[`door-probe.panel@${panel}`] = named(ofPanel)
  entry.pads!['door-probe.desk'] = named(ofDesk)
  writeFileSync(path, JSON.stringify(file, null, 2))
}

const tabs = (page: Page, id: string): Promise<number> => page.locator(tab(id)).count()

test('the drag of a pane that may not exist yet: cancelled, born at the drop, the same one after, on a desk\'s name, out of a closed pad', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  const userDir = join(home, 'user-dir')
  mkdirSync(userDir, { recursive: true })
  writeFileSync(join(userDir, 'settings.json'), JSON.stringify({ extensions: { enabled: ['door-probe'] } }))
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe, userDir))
    const one = await page.evaluate(() => window.__tether.activeDesk())
    const shell = await createShell(page, root)
    const first = 'process:primeira'
    const second = 'process:segunda'

    console.log('step 1: Esc')
    const before = await page.evaluate(() => window.__tether.panelIds())
    await rowOf(page, 'primeira')
    await drag(page, await point(page, ROW), await point(page, groupContent(shell)), 'esc')
    assert.deepEqual(await page.evaluate(() => window.__tether.panelIds()), before, 'Esc creates nothing')
    await page.mouse.move(400, 300)
    await drag(page, await point(page, tab(shell)), await point(page, groupContent(shell)))
    assert.deepEqual(await page.evaluate(() => window.__tether.panelIds()), before, 'a later drag is not taken for it')

    console.log('step 2: beside a pane')
    await drag(page, await point(page, ROW), await point(page, groupContent(shell), 0.94, 0.5))
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), first)
    assert.deepEqual(await places(page, first), [one])
    const left = await point(page, groupContent(shell))
    const right = await point(page, groupContent(first))
    assert.ok(right.x > left.x, 'a group of its own, on the side of the drop')

    console.log('step 3: the same pane again')
    await drag(page, await point(page, ROW), await point(page, groupContent(shell)))
    await page.waitForFunction(([a, b]) => document.querySelector(`.dv-groupview:has(.tether-tab[data-slot="${a}"]) .tether-tab[data-slot="${b}"]`) !== null, [shell, first] as const)
    assert.equal(await tabs(page, first), 1, 'one tab')

    console.log('step 4: a desk\'s name')
    const two = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), one)
    await rowOf(page, 'segunda')
    await drag(page, await point(page, ROW), await point(page, `#desk-switch .seg[data-desk="${two}"]`))
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), second)
    assert.deepEqual(await places(page, second), [two])
    assert.equal(await page.locator('dialog.move').count(), 0, 'no "Mover…"')
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), one, 'the person stays where she is')
    await rowOf(page, 'primeira')
    await drag(page, await point(page, ROW), await point(page, `#desk-switch .seg[data-desk="${two}"]`))
    await page.waitForSelector('dialog.move[open]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('dialog.move', { state: 'detached' })
    assert.deepEqual(await places(page, first), [one])

    // The special desks, as the capsule shows them now (app.desk-pane-drop.test.ts): never a fixed count.
    const bolts = await page.locator('#desk-switch .seg.drawer-bolt[data-drop-desk]').evaluateAll(els => els.map(e => (e as unknown as { dataset: Record<string, string> }).dataset.dropDesk!))
    assert.ok(bolts.length >= 1, 'the capsule shows at least one ⚡')
    const browserPill = '#desk-switch .seg.sys[data-system="browser.desk"][data-drop-desk="browser.desk"]'
    await page.waitForSelector(browserPill)
    const special = [
      ...bolts.map((desk, i) => ({ desk, at: `#desk-switch .seg.drawer-bolt[data-drop-desk="${desk}"]`, name: `gaveta-${i}`, again: i === 0 })),
      { desk: 'browser.desk', at: browserPill, name: 'navegador', again: true },
    ]
    for (const { desk, at, name, again } of special) {
      console.log(`step 4: ${desk}`)
      const id = `process:${name}`
      assert.deepEqual(await places(page, id), [], `${id} does not exist yet`)
      await rowOf(page, name)
      await drag(page, await point(page, ROW), await point(page, at))
      await page.waitForFunction(id => window.__tether.panelIds().includes(id), id)
      assert.deepEqual(await places(page, id), [desk], `one pane, born in ${desk}`)
      assert.equal(await page.locator('dialog.move').count(), 0, `${desk}: no "Mover…"`)
      assert.equal(await page.evaluate(() => window.__tether.activeDesk()), one, `${desk}: the person stays where she is`)
      if (!again) continue
      const all = await page.evaluate(() => window.__tether.panelIds())
      await drag(page, await point(page, ROW), await point(page, at))
      await page.waitForSelector('dialog.move[open]')
      const scopes = await page.locator('dialog.move .mv-row').evaluateAll(els => els.map(e => (e as unknown as { dataset: Record<string, string> }).dataset.scope).filter((v, i, a) => a.indexOf(v) === i))
      assert.deepEqual(scopes, [desk], `"Mover…" shows ${desk} alone`)
      assert.deepEqual(await page.evaluate(() => window.__tether.panelIds()), all, `${desk}: nothing is born`)
      await page.keyboard.press('Escape')
      await page.waitForSelector('dialog.move', { state: 'detached' })
      assert.deepEqual(await places(page, id), [desk], `${desk}: still the one pane`)
      assert.equal(await page.evaluate(() => window.__tether.activeDesk()), one, `${desk}: and still where she was`)
    }

    console.log('step 5: a closed pad')
    await rowOf(page, 'primeira')
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    await page.waitForFunction(() => window.__tether.padFrames().some(p => p.shown && p.panes.length > 0))
    const seed = (await page.evaluate(() => window.__tether.padFrames())).find(p => p.shown)!.panes[0]!
    await sleep(500) // the pad's frame takes the pad's size
    await drag(page, await point(page, ROW), await point(page, groupContent(seed, '.pad-frames')))
    assert.equal(await inPad(page, first), true)
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    await sleep(800) // debounced save
    await killElectron(app, root)
    app = undefined
    saveFrames(home, one, shell, 'guardada-guia', 'guardada-mesa') // for step 6
    ;({ app, page } = await launch(home, pipe, userDir))
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), shell)
    await page.evaluate(id => window.__tether.switchDesk(id), one)
    await rowOf(page, 'primeira')
    await drag(page, await point(page, ROW), await point(page, groupContent(shell)))
    await page.waitForFunction(([id, desk]) => window.__tether.deskOf(id!) === desk, [first, one] as const)
    assert.equal(await inPad(page, first), false, 'the pad gave it')
    assert.equal(await tabs(page, first), 1, 'and it is the only one')

    console.log('step 6: a frame never mounted')
    await page.evaluate(() => { (window.__tether.ext['door-probe']!.dragOfPads as () => void)() })
    for (const [pad, name] of [['door-probe.panel', 'guardada-guia'], ['door-probe.desk', 'guardada-mesa']] as const) {
      const id = `process:${name}`
      assert.equal((await mountedPads(page)).includes(pad), false, `${pad}: no frame of it was mounted in this run`)
      assert.deepEqual(await places(page, id), [], `${id} is in no desk`)
      assert.equal(await inPad(page, id), false, `${id} is in no live pad`)
      assert.equal(await tabs(page, id), 0, `${id} has no tab`)
      assert.equal(await page.evaluate(id => JSON.stringify(window.__tether.layout()).includes(`"${id}"`), id), true, `the layout knows ${id}`)
      await rowOf(page, name)
      await drag(page, await point(page, ROW), await point(page, groupContent(shell)))
      await page.waitForFunction(([id, desk]) => window.__tether.deskOf(id!) === desk, [id, one] as const)
      assert.equal((await mountedPads(page)).includes(pad), true, `${pad}: the drag mounted the frame that kept it`)
      assert.deepEqual(await places(page, id), [one], 'one pane, in the desk of the drop')
      assert.equal(await inPad(page, id), false, 'and none left in the pad')
      assert.equal(await page.locator(`.dv-groupview:has(${tab(shell)}) ${tab(id)}`).count(), 1, 'in the group it was dropped on')
      assert.equal(await tabs(page, id), 1, 'and it is the only one')
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
