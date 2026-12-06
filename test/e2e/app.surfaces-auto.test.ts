// E2E of the automatic page size of the native surfaces (app/main/surfaces.ts, `autoSize`): the visible surface defines the
// page, as a browser window's page follows the window. Same harness as app.surfaces.test.ts (probe extension built with
// TETHER_TEST_EXTENSIONS=1, hidden window, private home/pipe, real tetherd). What it counts, per gesture, is what the page
// sees: its size, its devicePixelRatio, and the resize events it got (a page that saw the 1×1 hidden view would count more):
//   1. born hidden: 1280×800 (the size before it is first on screen), no resize;
//   2. shown: the rectangle's size at scale 1 (effective = rectangle); each resize of the rectangle is one size for the page;
//   3. hidden again: the last visible size, never 1280×800 nor 1×1, the density unchanged, one resize at most for the move;
//      a rectangle set while hidden changes nothing until it shows;
//   4. fixed on request (setPageSize with a size): the page at that size, fitted; 'auto' brings the rectangle back;
//   5. a clipped screenshot's reset is repaired by reapplyEmulation while hidden.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { Surface, SurfaceState, TetherMain } from '../../app/main/ext-api.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type G = { __surfaceProbe: TetherMain; __s: Surface }
declare const window: { __tether: { connection(): { connected: boolean; pid?: number } | undefined } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-surfaces-auto-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

const PAGE = `<!doctype html><html><head><style>html,body{margin:0;height:100%;background:#2a4}</style></head><body><script>
window.__sizes = []
addEventListener('resize', () => { window.__sizes.push(innerWidth + 'x' + innerHeight) })
</script></body></html>`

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('surfaces: automatic page size follows the visible rectangle and keeps the last one hidden', { timeout: 240_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-surfaces-auto-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['surface-probe'] } }))
  const pagePath = join(home, 'page.html')
  writeFileSync(pagePath, PAGE)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const a = app

    /**
     * [innerWidth, innerHeight, devicePixelRatio], read until it is `want` (the hidden E2E window draws slowly, and a page that
     * follows its view natively takes the new size at its next frame) or 5 s went by; then the last read.
     */
    const metrics = async (want?: number[]): Promise<number[]> => {
      let got: number[] = []
      for (let i = 0; i < 20; i++) {
        await sleep(250)
        got = await a.evaluate(() => (globalThis as unknown as G).__s.webContents.executeJavaScript('[innerWidth, innerHeight, Math.round(devicePixelRatio * 1000) / 1000]') as Promise<number[]>)
        if (!want || want.every((n, k) => got[k] === n)) break
      }
      return got
    }
    /** The resize events the page saw since the last call. */
    const resizes = async (): Promise<string[]> => {
      await sleep(250)
      return a.evaluate(() => (globalThis as unknown as G).__s.webContents.executeJavaScript('window.__sizes.splice(0)') as Promise<string[]>)
    }
    const setRect = (r: { x: number; y: number; width: number; height: number }): Promise<SurfaceState> => a.evaluate((_e, r) => (globalThis as unknown as G).__s.setRect(r), r)
    const setVis = (v: 'hidden' | 'shown' | 'parked'): Promise<SurfaceState> => a.evaluate((_e, v) => (globalThis as unknown as G).__s.setVisibility(v), v)
    const setPageSize = (s: { width: number; height: number } | 'auto'): Promise<SurfaceState> => a.evaluate((_e, s) => (globalThis as unknown as G).__s.setPageSize(s), s)

    // ---- 1. born hidden ----
    const created: SurfaceState = await a.evaluate(async (_e, path) => {
      const g = globalThis as unknown as G
      g.__s = await g.__surfaceProbe.surfaces.create({ pageSize: { width: 1280, height: 800 }, autoSize: true, webPreferences: { partition: 'surface-probe' } })
      await g.__s.webContents.loadFile(path)
      return g.__s.state()
    }, pagePath)
    assert.equal(created.visibility, 'hidden')
    assert.equal(created.autoSize, true)
    const born = await metrics()
    const dpr = born[2]!
    console.log('born', born)
    assert.deepEqual(born.slice(0, 2), [1280, 800], 'never seen: 1280×800')
    assert.deepEqual(await resizes(), [])

    // ---- 2. shown: the rectangle, scale 1; each resize is one size ----
    await setRect({ x: 40, y: 30, width: 900, height: 600 })
    let st = await setVis('shown')
    assert.equal(st.scale, 1)
    assert.deepEqual(st.effective, { x: 40, y: 30, width: 900, height: 600 })
    assert.deepEqual(st.pageSize, { width: 900, height: 600 })
    assert.deepEqual(await metrics([900, 600, dpr]), [900, 600, dpr], 'shown: the tab\'s size, the screen\'s density')
    const shownResizes = await resizes()
    console.log('resizes on show', shownResizes)
    assert.deepEqual(shownResizes, ['900x600'], 'one size for the page on show (never 1×1 on the way)')

    for (const width of [700, 1100, 820]) await setRect({ x: 40, y: 30, width, height: 500 })
    assert.deepEqual(await metrics([820, 500, dpr]), [820, 500, dpr], 'follows the last resize')
    // The hidden E2E window draws slowly: resize events come at its frames, so they are gathered until the last size shows.
    const followed = await resizes()
    for (let i = 0; i < 20 && followed.at(-1) !== '820x500'; i++) followed.push(...await resizes())
    console.log('resizes on three resizes', followed)
    assert.ok(followed.length >= 1 && followed.length <= 3 && followed.at(-1) === '820x500', `one resize per change at most: ${followed}`)

    // ---- 3. hidden: the last visible size ----
    st = await setVis('hidden')
    assert.deepEqual(st.pageSize, { width: 820, height: 500 })
    assert.deepEqual(await metrics([820, 500, dpr]), [820, 500, dpr], 'hidden: the last visible size and the same density')
    assert.deepEqual(await resizes(), [], 'hiding is not a resize for the page')
    await setRect({ x: 0, y: 0, width: 640, height: 480 })
    assert.deepEqual(await metrics([820, 500, dpr]), [820, 500, dpr], 'a rectangle set while hidden waits for the show')
    st = await setVis('shown')
    assert.deepEqual(await metrics([640, 480, dpr]), [640, 480, dpr], 'shown again: the new rectangle')
    assert.deepEqual(await resizes(), ['640x480'])

    // ---- 4. fixed on request, then automatic again ----
    st = await setPageSize({ width: 1280, height: 800 })
    assert.equal(st.autoSize, false)
    assert.equal(st.scale, 0.5)
    assert.deepEqual(st.effective, { x: 0, y: 40, width: 640, height: 400 })
    assert.deepEqual((await metrics([1280, 800])).slice(0, 2), [1280, 800], 'fixed: the size asked, fitted')
    await setRect({ x: 0, y: 0, width: 700, height: 480 })
    assert.deepEqual((await metrics([1280, 800])).slice(0, 2), [1280, 800], 'fixed: the tab does not change it')
    st = await setPageSize('auto')
    assert.equal(st.autoSize, true)
    assert.equal(st.scale, 1)
    assert.deepEqual(await metrics([700, 480, dpr]), [700, 480, dpr], 'automatic again: the rectangle, at the screen\'s density')
    await resizes()

    // ---- 4b. fixed while hidden, then automatic again while still hidden: the last automatic size, not the fixed one ----
    await setVis('hidden')
    st = await setPageSize({ width: 1024, height: 768 })
    assert.deepEqual((await metrics([1024, 768])).slice(0, 2), [1024, 768], 'fixed while hidden')
    st = await setPageSize('auto')
    assert.deepEqual(st.pageSize, { width: 700, height: 480 })
    assert.deepEqual(await metrics([700, 480, dpr]), [700, 480, dpr], 'automatic while hidden: the size the person last saw')
    await setVis('shown')
    assert.deepEqual(await metrics([700, 480, dpr]), [700, 480, dpr])
    await resizes()

    // ---- 5. hidden, override lost behind the core's back (a clipped capture), then reapplied ----
    await setVis('hidden')
    await a.evaluate(() => (globalThis as unknown as G).__s.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride'))
    await a.evaluate(() => (globalThis as unknown as G).__s.reapplyEmulation())
    assert.deepEqual(await metrics([700, 480, dpr]), [700, 480, dpr], 'reapplied: the last visible size again')
    const shot = await a.evaluate(async () => { const img = await (globalThis as unknown as G).__s.capture(); return { empty: img.isEmpty(), ...img.getSize() } })
    console.log('hidden capture', shot)
    assert.ok(!shot.empty && shot.width >= 700 && shot.height >= 480, `hidden capture is the whole page: ${JSON.stringify(shot)}`)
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
