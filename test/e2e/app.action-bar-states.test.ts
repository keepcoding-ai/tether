// E2E of the three states a pin of an action bar can take, in the real window (a bar mounted by the test hook `testBar`
// on a surface of its own): a tetherd in this process on a private home and pipe, the real app, hidden window.
//   1. a pinned toggle (`checked`): aria-pressed true with the highlight look (the accent colour), false with the plain one;
//   2. a pinned action that is disabled stays at its place in the bar, disabled;
//   3. a swap pair (`slot`): changing the face keeps the button's place; unpinning through one face takes the slot out for
//      both, and pinning again through the other brings it back, all written under the slot's id.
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

type Row = { id: string; slot?: string; label: string; icon: string; pin?: 'icon' | 'primary' | 'highlight'; checked?: boolean; disabled?: boolean }
type Hooks = { testBar(host: string, surface: string, rows: Row[] | null): void }
declare const window: { __tether: Hooks; tether: { getUi(): Promise<{ menus?: unknown }> } }
declare const document: { getElementById(id: string): unknown; createElement(t: string): HTMLLike; body: { append(e: HTMLLike): void }; querySelector(s: string): HTMLLike | null }
declare function getComputedStyle(e: HTMLLike): { color: string; opacity: string }
declare function requestAnimationFrame(cb: () => void): void
interface HTMLLike { id: string; style: Record<string, string>; disabled: boolean; append(e: HTMLLike): void; remove(): void; getBoundingClientRect(): { left: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SURFACE = 'test-bar'
const BAR = '#tb-host .action-bar'
const SLOT = 'test.pause-resume'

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

const pause: Row = { id: 'test.pause', slot: SLOT, label: 'Pausar', icon: 'stop-circle', pin: 'icon' }
const resume: Row = { id: 'test.resume', slot: SLOT, label: 'Retomar', icon: 'arrow-clockwise', pin: 'icon' }
const rows = (o: { on?: boolean; disabled?: boolean; face?: Row } = {}): Row[] => [
  { id: 'test.follow', label: 'Seguir', icon: 'list-bullets', pin: 'icon', checked: o.on ?? true },
  { id: 'test.collapse', label: 'Recolher tudo', icon: 'arrows-in-line-vertical', pin: 'icon', ...(o.disabled ? { disabled: true } : {}) },
  o.face ?? pause,
  { id: 'test.search', label: 'Pesquisar', icon: 'magnifying-glass', pin: 'icon' },
]

const pin = (page: Page, id: string) => page.locator(`${BAR} .ab-act[data-id="${id}"]`)
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const show = async (page: Page, list: Row[]): Promise<void> => { await page.evaluate(([s, l]) => window.__tether.testBar('#tb-host', s, l), [SURFACE, list] as const); await frames(page) }
const xOf = (page: Page, id: string): Promise<number> => pin(page, id).evaluate(b => (b as unknown as HTMLLike).getBoundingClientRect().left)
const colorOf = (page: Page, id: string): Promise<string> => pin(page, id).evaluate(b => getComputedStyle(b as unknown as HTMLLike).color)
const closeMenu = async (p: Page): Promise<void> => {
  for (let i = 0; i < 3 && await p.locator('#ctx-menu').count(); i++) await p.keyboard.press('Escape')
  await p.waitForFunction(() => !document.getElementById('ctx-menu'))
}
const writtenMenus = (page: Page): Promise<string> => page.evaluate(async () => JSON.stringify((await window.tether.getUi()).menus ?? {}))

test('action bar: a toggle, a disabled pin and a swap pair, each in its place', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.evaluate(() => {
      const h = document.createElement('div')
      h.id = 'tb-host'
      Object.assign(h.style, { position: 'fixed', top: '60px', left: '60px', width: '520px', display: 'flex', zIndex: '9999' })
      document.body.append(h)
    })
    await show(page, rows())
    for (const id of ['test.follow', 'test.collapse', SLOT, 'test.search']) await pin(page, id).waitFor()
    const accent = await page.evaluate(() => {
      const probe = document.createElement('span'); probe.style.color = 'var(--accent)'; document.body.append(probe)
      const c = getComputedStyle(probe).color; probe.remove(); return c
    })

    // ---- 1. the toggle ----
    assert.equal(await pin(page, 'test.follow').getAttribute('aria-pressed'), 'true')
    assert.equal(await colorOf(page, 'test.follow'), accent, 'on: the highlight colour')
    await show(page, rows({ on: false }))
    assert.equal(await pin(page, 'test.follow').getAttribute('aria-pressed'), 'false')
    assert.notEqual(await colorOf(page, 'test.follow'), accent, 'off: the plain look')
    assert.equal(await pin(page, 'test.search').getAttribute('aria-pressed'), null, 'a row that is no toggle has no aria-pressed')

    // ---- 2. the disabled pin keeps its place ----
    const enabledX = await xOf(page, 'test.collapse')
    await show(page, rows({ disabled: true }))
    assert.equal(await pin(page, 'test.collapse').isVisible(), true, 'still in the bar')
    assert.equal(await pin(page, 'test.collapse').evaluate(b => (b as unknown as HTMLLike).disabled), true)
    assert.equal(await pin(page, 'test.collapse').evaluate(b => getComputedStyle(b as unknown as HTMLLike).opacity), '0.45')
    assert.equal(await xOf(page, 'test.collapse'), enabledX, 'at the same x')

    // ---- 3. the swap pair ----
    await show(page, rows())
    const slotX = await xOf(page, SLOT)
    assert.equal(await pin(page, SLOT).getAttribute('aria-label'), 'Pausar')
    await show(page, rows({ face: resume }))
    assert.equal(await pin(page, SLOT).getAttribute('aria-label'), 'Retomar', 'the other face shows')
    assert.equal(await xOf(page, SLOT), slotX, 'at the same x')
    assert.equal(await page.locator(`${BAR} .ab-act[data-id]`).count(), 4, 'one button for the pair')

    // Unpin through Retomar: the slot leaves the bar, for Pausar too.
    await pin(page, SLOT).click({ button: 'right' })
    await page.locator('#ctx-menu > li[data-row-id="pin.unpin"]').click()
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))
    await pin(page, SLOT).waitFor({ state: 'detached' })
    await show(page, rows({ face: pause }))
    assert.equal(await pin(page, SLOT).count(), 0, 'Pausar is unpinned too')
    // Pin again through Pausar, from the ⋮: Retomar shows there.
    await page.locator(`${BAR} .ab-more`).click()
    await page.locator(`#ctx-menu li[data-row-id="${SLOT}"]`).hover()
    await page.locator(`#ctx-menu li[data-row-id="${SLOT}"] > .ctx-slot button[data-mark="pin"]`).click()
    await pin(page, SLOT).waitFor()
    await closeMenu(page)
    await show(page, rows({ face: resume }))
    assert.equal(await pin(page, SLOT).getAttribute('aria-label'), 'Retomar')
    const menus = await writtenMenus(page)
    assert.ok(menus.includes(SLOT), `the marks are written under the slot id: ${menus}`)
    assert.ok(!menus.includes('test.pause"') && !menus.includes('test.resume'), `and never under a face's id: ${menus}`)

    await page.evaluate(() => window.__tether.testBar('#tb-host', '', null))
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
