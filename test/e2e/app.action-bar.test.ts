// E2E of an action bar edited where it stands (menu manifesto, "Construção 2: a barra"), on the header of a real pad (the
// "Contexto" pad, global, with a header): a tetherd in this process on a private home and pipe, the real app, hidden window.
//   1. two actions pinned from the ⋮'s rows come up in the bar;
//   2. right button on a pin: its menu sets the mode (data-mode), the text (data-text), the side (before the elastic space);
//   3. narrowing the header: texts drop before any pin leaves, and the ⋮ always stays;
//   4. dragging a pin onto the gap's right half takes it to the right side, and the release runs nothing;
//   5. "Desafixar" takes the pin out of the bar, and the action stays in the ⋮.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { togglePad(id: string): void }
declare const window: { __tether: Hooks }
declare const document: { getElementById(id: string): unknown; querySelector(s: string): El | null }
declare function requestAnimationFrame(cb: () => void): void
interface Rect { left: number; right: number; width: number }
interface El { hidden: boolean; dataset: Record<string, string>; classList: { contains(c: string): boolean }; children: ArrayLike<El>; className: string; style: Record<string, string>; getBoundingClientRect(): Rect; querySelectorAll(s: string): ArrayLike<El>; querySelector(s: string): El | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const PAD_ID = 'context.inspector'
const BAR = `[data-pad="${PAD_ID}"] .pad-head .action-bar`
const TOGGLE = 'pad.toggle'
const MOVE = 'pad.move-to-other-side'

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

const pin = (page: Page, id: string) => page.locator(`${BAR} .ab-act[data-id="${id}"]`)
const closeMenu = async (p: Page): Promise<void> => {
  for (let i = 0; i < 3 && await p.locator('#ctx-menu').count(); i++) await p.keyboard.press('Escape')
  await p.waitForFunction(() => !document.getElementById('ctx-menu'))
}
/** Right button on a pin, then a row of its menu. */
async function pinMenu(page: Page, id: string, row: string): Promise<void> {
  await pin(page, id).click({ button: 'right' })
  await page.locator(`#ctx-menu > li[data-row-id="${row}"]`).click()
  await page.waitForFunction(() => !document.getElementById('ctx-menu'))
}
/** Two frames: the bar's fit runs on the frame after the observer. */
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

test('action bar: the pin menu, narrowing, dragging and unpinning, on a pad\'s header', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.evaluate(id => window.__tether.togglePad(id), PAD_ID)
    await page.locator(BAR).waitFor()
    const more = page.locator(`${BAR} .ab-more`)

    // ---- 1. two pins from the ⋮'s rows ----
    await more.click()
    for (const id of [TOGGLE, MOVE]) {
      await page.locator(`#ctx-menu li[data-row-id="${id}"]`).hover()
      await page.locator(`#ctx-menu li[data-row-id="${id}"] > .ctx-slot button[data-mark="pin"]`).click()
      await pin(page, id).waitFor()
    }
    await closeMenu(page)

    // ---- 2. the pin's menu: mode, text, side ----
    await pin(page, TOGGLE).click({ button: 'right' })
    const rows = await page.locator('#ctx-menu > li[data-row-id]').evaluateAll(lis => lis.map(li => (li as unknown as El).dataset.rowId))
    assert.deepEqual(rows, ['pin.mode.none', 'pin.mode.secondary', 'pin.mode.primary', 'pin.mode.risk', 'pin.mode.accent', 'pin.text', 'pin.side.left', 'pin.side.right', 'pin.unpin'], 'the pin menu: modes, text, sides, "Desafixar" last')
    assert.equal(await page.locator('#ctx-menu > li[data-row-id="pin.mode.none"]').getAttribute('aria-checked'), 'true', 'the current mode reads checked')
    assert.equal(await page.locator('#ctx-menu > li[data-row-id="pin.mode.risk"] .pin-sample.pin-risk').count(), 1, 'each mode shows its sample')
    assert.equal(await page.locator('#ctx-menu .ctx-pins').count(), 0, 'the pin menu has no strip')
    assert.equal(await page.locator('#ctx-menu .ctx-mark').count(), 0, 'and its rows take no marks')
    await closeMenu(page)
    await pinMenu(page, TOGGLE, 'pin.mode.primary')
    await page.waitForSelector(`${BAR} .ab-act[data-id="${TOGGLE}"][data-mode="primary"]`)
    for (const id of [TOGGLE, MOVE]) {
      await pinMenu(page, id, 'pin.text')
      await page.waitForSelector(`${BAR} .ab-act[data-id="${id}"][data-text="true"]`)
    }

    // ---- 3. narrowing: texts drop before any pin leaves; the ⋮ stays ----
    type Fit = { compact: string[]; hidden: string[]; moreIn: boolean }
    const fitAt = async (width: number): Promise<Fit> => {
      await page.evaluate(([sel, w]) => { const h = document.querySelector(sel)!; h.style.width = `${w}px`; h.style.flex = 'none' }, [`[data-pad="${PAD_ID}"] .pad-head`, width] as const)
      await frames(page)
      await frames(page)
      return page.evaluate(sel => {
        const bar = document.querySelector(sel)!
        const acts = [...(bar.querySelectorAll('.ab-act[data-id]') as unknown as El[])]
        const m = bar.querySelector('.ab-more')!.getBoundingClientRect(), b = bar.getBoundingClientRect()
        return {
          compact: acts.filter(a => a.classList.contains('ab-compact') && !a.hidden).map(a => a.dataset.id!),
          hidden: acts.filter(a => a.hidden).map(a => a.dataset.id!),
          moreIn: m.width > 0 && m.left >= b.left - 0.5 && m.right <= b.right + 0.5,
        }
      }, BAR)
    }
    const full = (await page.locator(`[data-pad="${PAD_ID}"] .pad-head`).boundingBox())!.width
    const seen: Fit[] = []
    for (let w = Math.round(full); w >= 80; w -= 8) {
      const f = await fitAt(w)
      assert.ok(f.moreIn, `at ${w}px the ⋮ is in the bar`)
      seen.push(f)
      if (f.hidden.length === 2) break
    }
    const firstChange = seen.find(f => f.compact.length + f.hidden.length > 0)
    assert.ok(firstChange, 'narrowing changes the bar')
    assert.deepEqual(firstChange.hidden, [], 'the first thing given up is a text, not a pin')
    assert.deepEqual(firstChange.compact, [MOVE], 'the plainest mode gives its text first')
    const firstHide = seen.findIndex(f => f.hidden.length > 0)
    assert.ok(firstHide > 0, 'narrower, a pin leaves')
    assert.deepEqual(seen[firstHide]!.hidden, [MOVE], 'the plainest mode leaves first')
    // The room back: the bar comes back as it was.
    const back = await fitAt(Math.round(full))
    assert.deepEqual(back, seen[0], 'with the room back, the bar is as it was at that width')
    assert.ok(seen[0]!.hidden.length === 0, 'at the full width no pin is hidden')
    await page.evaluate(sel => { const h = document.querySelector(sel)!; h.style.width = ''; h.style.flex = '' }, `[data-pad="${PAD_ID}"] .pad-head`)

    // ---- 2b. text off, side left ----
    await pinMenu(page, TOGGLE, 'pin.text')
    await page.waitForSelector(`${BAR} .ab-act[data-id="${TOGGLE}"][data-text="false"]`)
    await pinMenu(page, MOVE, 'pin.side.left')
    await page.waitForSelector(`${BAR} .ab-act[data-id="${MOVE}"][data-side="left"]`)
    const order = (): Promise<string[]> => page.locator(`${BAR} > *`).evaluateAll(els => els.map(e => (e as unknown as El).dataset.id ?? (e as unknown as El).className))
    const o = await order()
    assert.ok(o.indexOf(MOVE) < o.findIndex(c => c === 'ab-sp'), `the left pin is before the elastic space (${o.join(' | ')})`)

    // ---- 4. drag: onto the gap's right half, the pin goes right ----
    const from = (await pin(page, MOVE).boundingBox())!
    const gap = (await page.locator(`${BAR} .ab-sp`).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    const tx = gap.x + gap.width * 0.8, ty = gap.y + gap.height / 2
    await page.mouse.move(tx, ty, { steps: 8 })
    assert.equal(await page.locator(`${BAR} .ab-sp[data-drop="right"]`).count(), 1, 'while dragging, the gap\'s right half is marked')
    await page.mouse.up()
    await page.waitForSelector(`${BAR} .ab-act[data-id="${MOVE}"][data-side="right"]`)
    const o2 = await order()
    assert.ok(o2.indexOf(MOVE) > o2.indexOf('ab-sp'), `dropped right, the pin is after the elastic space (${o2.join(' | ')})`)
    assert.equal(await page.locator('#ctx-menu').count(), 0, 'the drag ran nothing')

    // ---- 5. "Desafixar": out of the bar, still in the ⋮ ----
    await pinMenu(page, TOGGLE, 'pin.unpin')
    await pin(page, TOGGLE).waitFor({ state: 'detached' })
    await more.click()
    assert.equal(await page.locator(`#ctx-menu li[data-row-id="${TOGGLE}"]`).count(), 1, 'the unpinned action is in the ⋮')
    await closeMenu(page)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
