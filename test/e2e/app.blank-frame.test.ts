// E2E of the FIRST FRAME of a tab switch: the frame that shows the clicked tab active must show that terminal's content too.
// In the live window, switching back to an agent pane's tab painted the terminal area empty for a frame or two (the tab
// strip already right), then the content came. Here: one group with three live agent panes (a fake claude that prints
// numbered lines and idles) as tabs; tabs are clicked one after the other and every frame is looked at twice:
//   1. PAINTED frames (the truth): the window is offscreen in E2E, so Electron hands every frame it paints to the main
//      process (`webContents` 'paint'); the group's terminal area is cropped from each and must never be all background.
//      Before the switch it shows the old tab's lines, after it the new tab's: an empty area is the flash.
//   2. The page's state per frame (the why): a rAF loop resizes a 1px sentinel every frame, and a ResizeObserver on it runs
//      after every animation frame callback of that frame (xterm's renders included) and after layout, before paint. It
//      records whether the clicked tab is active and what its terminal holds then: the xterm mounted, a WebGL canvas and
//      whether it has pixels other than the background, DOM rows with text.
//
// Two waits are covered: back to a tab within HIDE_DELAY_MS (its view report "hidden" not sent yet) and after it.
// The test fails when a painted frame has the terminal area empty, or a sampled frame shows the clicked tab active with
// an empty terminal.
// Isolation: private home and pipe (in-process daemon), a fake claude adapter (no real agent can start); every kill by identity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import '../../src/agents/load.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeId(): string | undefined
  addSlotPane(slotId: string): void
  termOptions(slotId: string): { renderer: string } | undefined
  slots(): { slotId: string; status: string }[]
}
/** One painted frame, as the sampler saw it right before paint. */
type Frame = { t: number; active: boolean; shown: boolean; webgl: boolean; pixels: boolean; domText: boolean; mounted: boolean }
type Sampler = { frames: Frame[]; stop(): void }
declare const window: {
  __tether: Hooks
  __blank?: Sampler
  tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> }
  requestAnimationFrame(cb: (t: number) => void): number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
/** app/renderer/panel.ts HIDE_DELAY_MS (that module needs a DOM): how long a terminal is off screen before it is told hidden. */
const HIDE_DELAY_MS = 300
const PANES = 3
/** Frames sampled after each click. */
const FRAMES = 20
/** Rounds of each scenario (a frame race shows only sometimes). */
const ROUNDS = 4
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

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
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1400, 800) })
  await page.waitForFunction(() => document.documentElement.clientWidth >= 1300)
  return { app, page }
}

/** The tab of a pane in the desk in view (a desk out of view is an inert layer). */
const tabOf = (id: string): string => `.dv-tab:has([data-slot="${id}"]):not([inert] *)`

/** Starts sampling every painted frame for `id` (FRAMES frames); the result lands in window.__blank. */
function startSampler(page: Page, id: string): Promise<void> {
  return page.evaluate(({ id, frames }) => {
    const sentinel = document.createElement('div')
    sentinel.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0'
    document.body.append(sentinel)
    const probe = document.createElement('canvas')
    probe.width = 160; probe.height = 90
    const ctx = probe.getContext('2d', { willReadFrequently: true })!
    const out: Frame[] = []
    let stopped = false
    let wide = false
    const sample = (): Frame => {
      const tab = [...document.querySelectorAll(`.dv-tab:has([data-slot="${id}"])`)].find(t => !t.closest('[inert]'))
      const active = !!tab?.classList.contains('dv-active-tab')
      const panel = document.querySelector<HTMLElement>(`.panel[data-slot-id="${id}"]`)
      const host = panel?.querySelector<HTMLElement>('.panel-term')
      const shown = !!host?.isConnected && host.clientHeight > 0 && (host.checkVisibility?.({ visibilityProperty: true }) ?? true)
      const xterm = host?.querySelector<HTMLElement>('.xterm')
      let webgl = false
      let pixels = false
      for (const c of host?.querySelectorAll('canvas') ?? []) {
        const gl = c.getContext('webgl2')
        if (!gl || c.width === 0 || c.height === 0) continue
        webgl = true
        ctx.clearRect(0, 0, probe.width, probe.height)
        ctx.drawImage(c, 0, 0, probe.width, probe.height)
        const d = ctx.getImageData(0, 0, probe.width, probe.height).data
        // Content = pixels that differ from the most common colour (the background) by more than a hair.
        const counts = new Map<number, number>()
        for (let i = 0; i < d.length; i += 4) { const k = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!; counts.set(k, (counts.get(k) ?? 0) + 1) }
        let bg = 0; let best = -1
        for (const [k, n] of counts) if (n > best) { best = n; bg = k }
        let differ = 0
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue
          const dr = Math.abs(d[i]! - (bg >> 16)); const dg = Math.abs(d[i + 1]! - ((bg >> 8) & 255)); const db = Math.abs(d[i + 2]! - (bg & 255))
          if (dr + dg + db > 30) differ++
        }
        if (differ > 20) pixels = true
      }
      const rows = host?.querySelector<HTMLElement>('.xterm-rows')
      const domText = !!rows && rows.isConnected && (rows.textContent ?? '').trim().length > 0
      return { t: performance.now(), active, shown, webgl, pixels, domText, mounted: !!xterm }
    }
    const ro = new ResizeObserver(() => {
      if (stopped) return
      out.push(sample())
      if (out.length >= frames) stop()
    })
    const stop = (): void => { stopped = true; ro.disconnect(); sentinel.remove() }
    ro.observe(sentinel)
    const tick = (): void => {
      if (stopped) return
      wide = !wide
      sentinel.style.width = wide ? '2px' : '1px'
      window.requestAnimationFrame(tick)
    }
    window.__blank = { frames: out, stop }
    window.requestAnimationFrame(tick)
  }, { id, frames: FRAMES })
}

/** A frame Electron painted: when, and how many pixels of the terminal area differ from its background. */
type Painted = { t: number; differ: number }
type Switch = { scenario: string; to: string; frames: Frame[]; painted: Painted[] }
/** Fewer differing pixels than this in the terminal area (sampled every other pixel) is an empty terminal. */
const PAINT_CONTENT_MIN = 200

/**
 * Listens to the frames the offscreen window paints (once per app); `armPaint` starts keeping, for each, the count of
 * pixels of `rect` (CSS px of a `viewWidth` wide page) that differ from the most common colour there (the background).
 */
async function listenPaint(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    type State = { armed: boolean; rect?: { x: number; y: number; width: number; height: number }; viewWidth: number; frames: { t: number; differ: number }[] }
    const g = globalThis as unknown as { __paint: State }
    g.__paint = { armed: false, viewWidth: 0, frames: [] }
    BrowserWindow.getAllWindows()[0]!.webContents.on('paint', (_e, _dirty, image) => {
      const p = g.__paint
      if (!p.armed || !p.rect) return
      const scale = image.getSize().width / p.viewWidth
      const r = { x: Math.round(p.rect.x * scale), y: Math.round(p.rect.y * scale), width: Math.round(p.rect.width * scale), height: Math.round(p.rect.height * scale) }
      const bmp = image.crop(r).toBitmap() // BGRA
      const counts = new Map<number, number>()
      const px: number[] = []
      for (let y = 0; y < r.height; y += 2) for (let x = 0; x < r.width; x += 2) {
        const i = (y * r.width + x) * 4
        const k = (bmp[i + 2]! << 16) | (bmp[i + 1]! << 8) | bmp[i]!
        px.push(k)
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
      let bg = 0; let best = -1
      for (const [k, n] of counts) if (n > best) { best = n; bg = k }
      let differ = 0
      for (const k of px) if (Math.abs((k >> 16) - (bg >> 16)) + Math.abs(((k >> 8) & 255) - ((bg >> 8) & 255)) + Math.abs((k & 255) - (bg & 255)) > 30) differ++
      p.frames.push({ t: Date.now(), differ })
    })
  })
}

/** Clicks the tab of `id` with both samplers running; returns what the page held per frame and what was painted. */
async function clickAndSample(app: ElectronApplication, page: Page, id: string, scenario: string): Promise<Switch> {
  // The group's terminal area (every tab of the group has the same), inside the card's rounded border.
  const area = await page.evaluate(id => {
    const tab = [...document.querySelectorAll(`.dv-tab:has([data-slot="${id}"])`)].find(t => !t.closest('[inert]'))!
    const r = tab.closest('.dv-groupview')!.querySelector('.dv-content-container')!.getBoundingClientRect()
    return { rect: { x: r.x + 8, y: r.y + 8, width: r.width - 16, height: r.height - 16 }, viewWidth: document.documentElement.clientWidth }
  }, id)
  await app.evaluate((_e, area) => { Object.assign((globalThis as unknown as { __paint: object }).__paint, { ...area, armed: true, frames: [] }) }, area)
  await startSampler(page, id)
  await page.locator(tabOf(id)).first().click()
  await page.waitForFunction(n => (window.__blank?.frames.length ?? 0) >= n, FRAMES, { timeout: 10_000 })
  const frames = await page.evaluate(() => window.__blank!.frames.slice())
  const painted = await app.evaluate(() => {
    const p = (globalThis as unknown as { __paint: { armed: boolean; frames: { t: number; differ: number }[] } }).__paint
    p.armed = false
    return p.frames.slice()
  })
  return { scenario, to: id, frames, painted }
}

/** A frame that shows the clicked tab active but no content in its terminal. */
const blank = (f: Frame): boolean => f.active && !(f.pixels || f.domText)

const describe = (s: Switch): string => {
  const t0 = s.frames[0]?.t ?? 0
  const painted = s.painted.map(p => p.differ < PAINT_CONTENT_MIN ? `EMPTY(${p.differ})` : String(p.differ)).join(',')
  return `${s.scenario} -> ${s.to}: painted ${painted}\n    page ` + s.frames.slice(0, 8).map(f => `[${(f.t - t0).toFixed(0)}ms ${f.active ? 'A' : '-'}${f.shown ? 'S' : '-'}${f.mounted ? 'M' : '-'} ${f.webgl ? (f.pixels ? 'gl+' : 'gl0') : 'dom'}${f.domText ? '+' : '0'}]`).join(' ')
}

test('a tab switch paints the terminal content in the first frame that shows the tab', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  // A claude that prints numbered lines and idles: a live agent pane with visible text, no real agent.
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return {
        command: process.execPath,
        args: ['-e', `for (let i = 1; i <= 40; i++) process.stdout.write('linha ' + i + ' do agente ${input.slot.name ?? ''} \\u2588\\u2588\\u2588\\u2588 texto visivel\\r\\n'); setInterval(() => {}, 1 << 30)`],
        cwd: input.slot.cwd,
        env,
      }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await listenPaint(app)
    const ids: string[] = []
    for (let i = 0; i < PANES; i++) {
      const name = `agente-${i + 1}`
      const id = await page.evaluate(async ({ cwd, name }) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name, start: true })).slot!.slotId, { cwd: home, name })
      await page.waitForFunction(id => { window.__tether.addSlotPane(id); return window.__tether.panelIds().includes(id) }, id, { polling: 200 })
      ids.push(id)
      // Each pane shows its lines before the next one comes (it is the active tab while it prints).
      await page.waitForFunction(id => (document.querySelector(`.panel[data-slot-id="${id}"] .panel-term`) as HTMLElement | null)?.isConnected === true, id)
      await page.waitForFunction(id => window.__tether.termOptions(id)?.renderer === 'webgl', id, { timeout: 20_000 })
      await sleep(1500)
    }
    // The panes are live agents (a stopped pane out of view releases its xterm: that remount is another matter).
    const states = await page.evaluate(ids => ids.map(id => window.__tether.slots().find(s => s.slotId === id)?.status), ids)
    assert.deepEqual(states, ids.map(() => 'running'), `the fake agents run (${states.join(',')})`)
    const [a, b] = ids as [string, string, string]
    const switches: Switch[] = []

    // After the delay: the pane was out of view for longer than HIDE_DELAY_MS (told hidden: WebGL released, rendering held).
    for (let r = 0; r < ROUNDS; r++) {
      for (const id of [a, b]) {
        switches.push(await clickAndSample(app, page, id, `after ${HIDE_DELAY_MS} ms`))
        await sleep(HIDE_DELAY_MS * 3)
      }
    }
    // Within the delay: back to a tab left less than HIDE_DELAY_MS ago (not told hidden yet).
    for (let r = 0; r < ROUNDS; r++) {
      await page.locator(tabOf(a)).first().click()
      await sleep(HIDE_DELAY_MS * 3)
      await page.locator(tabOf(b)).first().click()
      await sleep(HIDE_DELAY_MS / 3)
      switches.push(await clickAndSample(app, page, a, `within ${HIDE_DELAY_MS} ms`))
    }

    const report = switches.map(describe).join('\n')
    console.log(`\nframes after each click (painted: differing pixels of the terminal area per painted frame; page: [ms since the first sampled frame, A=tab active S=shown M=xterm mounted, dom|gl+ (pixels)|gl0 (none), DOM rows + text / 0 empty]):\n${report}\n`)
    const failed: string[] = []
    for (const s of switches) {
      const first = s.frames.findIndex(f => f.active)
      if (first < 0) { failed.push(`${s.scenario} -> ${s.to}: the tab never became active in ${FRAMES} frames`); continue }
      const empty = s.frames.filter(blank).length
      if (empty > 0) failed.push(`${s.scenario} -> ${s.to}: ${empty} sampled frame(s) with the tab active and the terminal empty`)
      const emptyPainted = s.painted.filter(p => p.differ < PAINT_CONTENT_MIN).length
      if (s.painted.length === 0) failed.push(`${s.scenario} -> ${s.to}: no painted frame captured`)
      if (emptyPainted > 0) failed.push(`${s.scenario} -> ${s.to}: ${emptyPainted} painted frame(s) with the terminal area empty`)
    }
    assert.equal(failed.length, 0, `${failed.length} switch(es) painted an empty terminal:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
