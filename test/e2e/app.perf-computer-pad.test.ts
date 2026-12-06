// E2E bench of the pad "Computador" on the resources mold (extensions/computer/pad.ts), against the real app (hidden window,
// private home and pipe, its own tetherd): 300 sessions of 30 actions (6 agents × 50, written into the home before the app
// opens, each with two screens). The checks are COUNTS per gesture, independent of the machine:
//   A. rows in the pad's DOM ≤ 2 × the rows its viewport shows, with every group open, at the top, the middle and the end;
//   B. the screens asked of the daemon are those of rows in view only (not the overscan, not the rest of the list), each once:
//      scrolling back to the top asks none again (the cache holds more screens than the list has rows);
//   C. the replay of a session of 30 actions holds a window of its action list, and asks one screen per step shown.
// Times (the pad's first fill, the gestures) are printed, never asserted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
    computerPadExpand(owner: string): void
  }
}

const pipe = `\\\\.\\pipe\\tether-perf-cupad-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const SCROLLER = `${PAD} .rpad-list > .rpad-scroller`
const AGENTS = 6, PER_AGENT = 50, ACTIONS = 30

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('perf: the Computador pad with 300 sessions keeps the DOM and the screens to the rows in view', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-cupad-'))
  const now = Date.now()
  const seeded = seedSessions(home, Array.from({ length: AGENTS * PER_AGENT }, (_, i) => ({
    slotId: `bench-${i % AGENTS}`, name: `Agente ${i % AGENTS}`, startedAt: now - (i + 1) * 3_600_000, actions: ACTIONS, failAt: [7], shotsAt: [0, ACTIONS - 1],
  })))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env = cleanEnv()
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_DAEMON_START_TIMEOUT_MS: '90000' })
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const win: Page = await app.firstWindow()
    win.setDefaultTimeout(10_000)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await win.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const jpeg = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(16 * 9 * 4, 180), { width: 16, height: 9 }).toJPEG(80).toString('base64'))
    writeShots(home, seeded, jpeg)
    const pad = async (reset = false): Promise<PadTestView> => (await win.evaluate(r => window.__tether.computerPad(r), reset))!
    /** The screens' keys of the session rows that intersect the viewport now (read in the page, for the check only). */
    const inViewKeys = (): Promise<string[]> => win.evaluate(sel => {
      const s = document.querySelector<HTMLElement>(sel)!
      const top = s.scrollTop, h = s.clientHeight
      return [...s.querySelectorAll<HTMLElement>('.rpad-item')].filter(r => {
        const y = Number(/translateY\((\d+)px\)/.exec(r.style.transform)?.[1] ?? -1e9)
        return y + r.offsetHeight > top && y < top + h
      }).map(r => r.querySelector<HTMLImageElement>('.cu-sthumb-img')?.dataset.key ?? '').filter(Boolean)
    }, SCROLLER)

    let t0 = Date.now()
    await win.evaluate(() => window.__tether.computerPadOpen())
    let v = await until('300 sessions, one row per agent', async () => {
      const x = await pad()
      return x && /^0 ativas · 300 encerradas · 0 na lixeira/.test(x.view.header) && x.view.rows === AGENTS ? x : undefined
    })
    console.log(`pad filled in ${Date.now() - t0} ms: ${v.view.header}`)
    assert.equal(v.shots.requests, 0, 'collapsed: no screen asked')

    // ---- A and B. every group open: the DOM holds the rows in view, and only their screens are asked ----
    t0 = Date.now()
    for (let a = 0; a < AGENTS; a++) await win.evaluate(o => window.__tether.computerPadExpand(o), `bench-${a}`)
    await until('every group open', async () => { const x = await pad(); return x.view.expanded.length === AGENTS && x.view.rows > AGENTS })
    console.log(`groups opened in ${Date.now() - t0} ms`)
    const total = AGENTS + AGENTS * PER_AGENT
    const asked = new Set<string>()
    let repeats = 0
    const settle = async (where: string): Promise<PadTestView> => {
      // The screens of the rows in view arrive (each row in view either has its screen or it is on the way).
      await until(`${where}: the screens in view`, async () => {
        const x = await pad()
        const keys = await inViewKeys()
        return keys.length > 0 && keys.every(k => x.rows.some(r => r.thumb === k && r.thumbLoaded))
      })
      await sleep(300)
      return pad(true)
    }
    const check = async (x: PadTestView, where: string): Promise<void> => {
      const keys = new Set(await inViewKeys())
      for (const k of x.shots.keys) { if (asked.has(k)) repeats++; asked.add(k) }
      console.log(`${where}: ${x.view.rows} rows in the DOM, ${x.view.visible} visible, of ${total}; ${x.shots.requests} screens asked, ${keys.size} rows in view`)
      assert.ok(x.view.visible > 0, `${where}: the viewport shows rows`)
      assert.ok(x.view.rows <= 2 * x.view.visible, `${where}: ${x.view.rows} rows in the DOM for ${x.view.visible} visible`)
      assert.ok(x.shots.requests <= x.view.visible, `${where}: ${x.shots.requests} screens asked for ${x.view.visible} visible rows`)
      const outside = x.shots.keys.filter(k => !keys.has(k))
      assert.deepEqual(outside, [], `${where}: screens asked for rows out of view`)
    }
    v = await settle('top')
    await check(v, 'top')
    for (const where of ['middle', 'end'] as const) {
      await win.evaluate(a => {
        const s = document.querySelector<HTMLElement>(a.sel)!
        s.scrollTop = a.where === 'end' ? s.scrollHeight : Math.round(s.scrollHeight / 2)
      }, { sel: SCROLLER, where })
      const before = v.view.scrollTop
      await until(`scrolled to the ${where}`, async () => (await pad()).view.scrollTop > before)
      v = await settle(where)
      await check(v, where)
      const dom = await win.locator(`${PAD} .rpad-row`).count()
      assert.ok(dom <= 2 * v.view.visible, `${where}: the document holds ${dom} rows`)
    }
    await win.evaluate(sel => { document.querySelector<HTMLElement>(sel)!.scrollTop = 0 }, SCROLLER)
    await until('back at the top', async () => (await pad()).view.scrollTop === 0)
    v = await settle('top again')
    console.log(`top again: ${v.shots.requests} screens asked`)
    assert.equal(v.shots.requests, 0, 'back at the top: every screen comes from the cache')
    assert.equal(repeats, 0, 'no screen asked twice')

    // ---- C. the replay of one session ----
    const row = v.rows.find(r => r.kind === 'item')!
    t0 = Date.now()
    await win.locator(`${PAD} .rpad-row[data-key="${row.key}"] .cu-start`).click()
    v = await until('the replay', async () => { const x = await pad(); return x.replay && !x.replay.loading && x.replay.frameLoaded && x.replay.listRows > 0 ? x : undefined })
    console.log(`replay of ${v.replay!.count} actions open in ${Date.now() - t0} ms, ${v.replay!.listRows} action rows in the DOM`)
    assert.equal(v.replay!.count, ACTIONS)
    assert.ok(v.replay!.listRows < ACTIONS, `the action list holds ${v.replay!.listRows} rows of ${ACTIONS}`)
    await pad(true)
    for (let i = 0; i < ACTIONS - 1; i++) await win.keyboard.press('ArrowRight')
    v = await until('the last step', async () => { const x = await pad(); return x.replay?.step === ACTIONS - 1 && x.replay.frameLoaded ? x : undefined })
    console.log(`${ACTIONS - 1} steps: ${v.shots.requests} screens asked`)
    assert.ok(v.shots.requests <= 1, `stepping through asks a screen only when it changes (${v.shots.requests})`)
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).view.mode === 'list')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
